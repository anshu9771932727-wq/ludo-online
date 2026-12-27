FROM eclipse-temurin:21-jdk
WORKDIR /app
COPY Server.java ./
COPY web ./web
RUN javac -d out Server.java
CMD ["java","-Xmx300m","-cp","out","Server"]
